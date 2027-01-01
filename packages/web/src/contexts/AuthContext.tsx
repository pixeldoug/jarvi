import React, { createContext, useContext, useState, useEffect, useRef, ReactNode } from 'react';
import { usePostHog } from 'posthog-js/react';
import { trackRegistrationCompleted } from '../lib/openaiPixel';
import { shouldEmitProductAnalytics, shouldTrackProductUser } from '../lib/productAnalytics';
import { getFbCookies } from '../lib/metaPixel';
import { clearOnboardingChatSeed } from '../lib/onboardingChatSeed';
import { clearCheckoutOpened } from '../lib/directCheckout';
import { clearSignupPlan } from '../lib/signupPlan';
import { clearSignupTasks } from '../lib/signupTasks';
import { fetchOfficialOffer, pauseOfferVisit, readOpenAiAdsContext, readOfferVisit, type OfferVisit } from '../lib/attribution';
import { isLocale } from '@jarvi/shared';
import { applyLocale, getCurrentLocale, i18n, useLocale } from '../i18n';

interface User {
  hasOffer?: boolean;
  id: string;
  email: string;
  name: string;
  preferred_name?: string;
  avatar?: string;
  subscription_status?: 'none' | 'trialing' | 'active' | 'past_due' | 'canceled';
  authProvider?: 'email' | 'google' | 'apple' | 'whatsapp';
  hasPassword?: boolean;
  onboardingCompletedAt?: string | null;
  whatsappVerified?: boolean;
  whatsappPhone?: string;
  emailVerified?: boolean;
  /** Recap de tarefas vencidas on the Tasks page (Settings › Tarefas); absent = on */
  overdueRecapEnabled?: boolean;
  /** UI language saved on the server ('pt-BR' | 'en-US'); wins over the browser's */
  locale?: string;
}

interface RegisterMeta {
  fbc?: string;
  fbp?: string;
  eventId?: string;
  eventSourceUrl?: string;
}

interface GoogleMeta {
  fbc?: string;
  fbp?: string;
  /** The terms for new accounts are not on screen (sign-in page). */
  termsHeld?: boolean;
}

export interface LoginError extends Error {
  pendingVerification?: boolean;
  email?: string;
  /** No account yet: the API only opens one after the terms were on screen. */
  termsNeeded?: boolean;
}

interface AuthContextType {
  signupVisit: ReturnType<typeof readOfferVisit>;
  endVisit: (id: unknown) => void;
  user: User | null;
  token: string | null;
  isLoading: boolean;
  login: (email: string, password: string) => Promise<void>;
  loginWithGoogle: (
    idToken: string,
    onboarding?: unknown,
    meta?: GoogleMeta,
  ) => Promise<{ isNewUser: boolean }>;
  register: (email: string, name: string, password: string, meta?: RegisterMeta) => Promise<void>;
  acceptSession: (token: string, user: User) => void;
  logout: () => void;
  updateUser: (updates: Partial<User>) => void;
  addPasswordToGoogleAccount: (password: string) => Promise<void>;
  addEmailToWhatsappAccount: (email: string, password: string) => Promise<{ devCode?: string }>;
  verifyAddedEmail: (email: string, code: string) => Promise<void>;
  disconnectGoogle: () => Promise<void>;
  disconnectEmailLogin: () => Promise<void>;
  unlinkWhatsApp: () => Promise<void>;
  linkGoogleAccount: (idToken: string) => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};

interface AuthProviderProps {
  children: ReactNode;
}

export const AuthProvider: React.FC<AuthProviderProps> = ({ children }) => {
  // Keep the terms rendered in this tab stable. A different tab may have
  // consumed or suspended the shared cookie since the form was opened.
  const [signupVisit, setSignupVisit] = useState(readOfferVisit);
  // The official offer, when there is one, wins over a visit of the experiment.
  const official = useRef<OfferVisit | null>(null);
  const currentVisit = () => official.current ?? readOfferVisit();
  const checkedVisit = () => {
    const now = currentVisit();
    if (now?.id !== signupVisit?.id || now?.variant !== signupVisit?.variant) {
      setSignupVisit(now);
      throw new Error(i18n.t('subscription:recovery.changed'));
    }
    return now?.id;
  };
  const endVisit = (id: unknown) => {
    pauseOfferVisit(id);
    setSignupVisit(currentVisit());
    // The API may have refused because the official offer changed.
    void loadOfficialOffer();
  };
  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const posthog = usePostHog();

  const API_BASE_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:3001';

  const loadOfficialOffer = async () => {
    const locale = getCurrentLocale();
    const offer = await fetchOfficialOffer(API_BASE_URL, locale);
    // The language changed meanwhile: the answer to the new one has its prices.
    if (offer === undefined || locale !== getCurrentLocale()) return;
    official.current = offer;
    setSignupVisit(currentVisit());
  };

  // Only signed-out people can create an account. The prices follow the language.
  const uiLocale = useLocale();
  useEffect(() => {
    if (!isLoading && !localStorage.getItem('jarvi_token')) void loadOfficialOffer();
  }, [isLoading, uiLocale]);

  // Language: the one saved for the user wins (docs/decisions/0005-i18n.md).
  // Runs when the user (or their saved locale) changes, not on every UI change.
  const userLocale = user?.locale;
  useEffect(() => {
    if (isLocale(userLocale) && userLocale !== getCurrentLocale()) {
      void applyLocale(userLocale);
    }
  }, [user?.id, userLocale]);

  // Keep user.locale in step when the language is changed in the UI
  // (changeLocale also saves it on the server).
  useEffect(() => {
    const syncUserLocale = (lng: string) => {
      if (!isLocale(lng)) return;
      setUser((prev) => (prev && prev.locale !== lng ? { ...prev, locale: lng } : prev));
    };
    i18n.on('languageChanged', syncUserLocale);
    return () => {
      i18n.off('languageChanged', syncUserLocale);
    };
  }, []);

  useEffect(() => {
    // Check for existing token on app start
    const existingToken = localStorage.getItem('jarvi_token');
    if (existingToken) {
      setToken(existingToken);
      fetchUserProfile(existingToken);
    } else {
      clearOnboardingChatSeed();
      setIsLoading(false);
    }
  }, []);

  const fetchUserProfile = async (authToken: string) => {
    try {
      const response = await fetch(`${API_BASE_URL}/api/auth/profile`, {
        headers: {
          'Authorization': `Bearer ${authToken}`,
          'Content-Type': 'application/json',
        },
      });

      if (response.ok) {
        const userData = await response.json();
        setUser(userData);

        if (posthog && shouldTrackProductUser(userData.email)) {
          posthog.identify(userData.id, {
            email: userData.email,
            name: userData.name,
            user_id: userData.id,
            subscription_status: userData.subscription_status ?? 'none',
          });
        }
      } else {
        // Token is invalid, remove it
        localStorage.removeItem('jarvi_token');
        clearOnboardingChatSeed();
        setToken(null);
      }
    } catch (error) {
      console.error('Error fetching user profile:', error);
      localStorage.removeItem('jarvi_token');
      setToken(null);
    } finally {
      setIsLoading(false);
    }
  };

  const login = async (email: string, password: string) => {
    try {
      setIsLoading(true);
      const response = await fetch(`${API_BASE_URL}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ email, password }),
      });

      const data = await response.json();

      if (!response.ok) {
        // Check if email verification is pending
        if (data.pendingVerification) {
          const error = new Error(data.message || i18n.t('auth:errors.emailNotVerified')) as LoginError;
          error.pendingVerification = true;
          error.email = data.email;
          throw error;
        }
        throw new Error(data.error || i18n.t('auth:errors.loginFailed'));
      }

      setToken(data.token);
      setUser(data.user);
      localStorage.setItem('jarvi_token', data.token);

      if (posthog && shouldTrackProductUser(data.user.email)) {
        posthog.identify(data.user.id, {
          email: data.user.email,
          name: data.user.name,
          user_id: data.user.id,
          subscription_status: data.user.subscription_status ?? 'none',
        });
        posthog.capture('user_logged_in', { method: 'email' });
      }
    } catch (error) {
      console.error('Login error:', error);
      throw error;
    } finally {
      setIsLoading(false);
    }
  };

  const loginWithGoogle = async (
    idToken: string,
    onboarding?: unknown,
    meta?: GoogleMeta,
  ) => {
    try {
      setIsLoading(true);
      const fb = getFbCookies();
      const openai = readOpenAiAdsContext();
      // Language for a new account (docs/decisions/0005-i18n.md). The API checks the
      // terms on screen only when it creates one: signing in must not depend on them.
      const body: Record<string, unknown> = { idToken, locale: getCurrentLocale(), offerVisit: meta?.termsHeld ? undefined : signupVisit?.id, ...openai };
      if (onboarding) body.onboarding = onboarding;
      const fbc = meta?.fbc || fb.fbc;
      const fbp = meta?.fbp || fb.fbp;
      if (fbc) body.fbc = fbc;
      if (fbp) body.fbp = fbp;
      const response = await fetch(`${API_BASE_URL}/api/auth/google`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });

      if (!response.ok) {
        const errorData = await response.json();
        const error = new Error(errorData.error || i18n.t('auth:google.errors.failed')) as LoginError;
        if (errorData.code === 'OFFER_CHANGED') {
          endVisit(body.offerVisit);
          error.termsNeeded = true;
        }
        throw error;
      }

      const data = await response.json();
      setToken(data.token);
      setUser(data.user);
      localStorage.setItem('jarvi_token', data.token);

      if (posthog && shouldTrackProductUser(data.user.email)) {
        posthog.identify(data.user.id, {
          email: data.user.email,
          name: data.user.name,
          user_id: data.user.id,
          subscription_status: data.user.subscription_status ?? 'none',
        });
        posthog.capture('user_logged_in', { method: 'google' });
      }

      if (data.isNewUser) {
        endVisit(body.offerVisit);
        trackRegistrationCompleted(data.user?.id ? `cr_${data.user.id}` : undefined);
      }

      return { isNewUser: Boolean(data.isNewUser) };
    } catch (error) {
      console.error('Google login error:', error);
      throw error;
    } finally {
      setIsLoading(false);
    }
  };

  const register = async (
    email: string,
    name: string,
    password: string,
    meta?: RegisterMeta,
  ): Promise<void> => {
    try {
      setIsLoading(true);
      const fb = getFbCookies();
      const openai = readOpenAiAdsContext();
      const offerVisit = checkedVisit();
      const response = await fetch(`${API_BASE_URL}/api/auth/register`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          email,
          name,
          password,
          // Language for the new account (docs/decisions/0005-i18n.md).
          locale: getCurrentLocale(),
          fbc: meta?.fbc || fb.fbc,
          fbp: meta?.fbp || fb.fbp,
          eventId: meta?.eventId,
          offerVisit,
          ...openai,
          eventSourceUrl: meta?.eventSourceUrl || openai.eventSourceUrl,
        }),
      });

      const data = await response.json();

      if (response.ok || data.code === 'OFFER_CHANGED') endVisit(offerVisit);
      if (data.pendingVerification) {
        const error = new Error(data.message || i18n.t('auth:errors.checkEmailToLogin')) as LoginError;
        error.pendingVerification = true;
        error.email = data.email;
        throw error;
      }

      if (!response.ok) {
        throw new Error(data.error || i18n.t('auth:errors.createAccountFailed'));
      }

      throw new Error(i18n.t('auth:errors.createAccountFailed'));
    } catch (error) {
      console.error('Registration error:', error);
      throw error;
    } finally {
      setIsLoading(false);
    }
  };

  const persistSession = (nextToken: string, nextUser: User) => {
    setToken(nextToken);
    setUser(nextUser);
    localStorage.setItem('jarvi_token', nextToken);
  };

  const acceptSession = (nextToken: string, nextUser: User) => {
    persistSession(nextToken, nextUser);
    if (!posthog || !shouldTrackProductUser(nextUser.email)) return;
    posthog.identify(nextUser.id, {
      email: nextUser.email || undefined,
      name: nextUser.name,
      user_id: nextUser.id,
      auth_provider: nextUser.authProvider,
      subscription_status: nextUser.subscription_status ?? 'none',
    });
  };

  const logout = () => {
    if (posthog && shouldEmitProductAnalytics()) {
      posthog.capture('user_logged_out');
    }
    if (posthog) {
      posthog.reset();
    }
    setUser(null);
    setToken(null);
    localStorage.removeItem('jarvi_token');
    clearOnboardingChatSeed();
    clearSignupTasks();
    clearSignupPlan();
    clearCheckoutOpened();
    window.location.href = '/login';
  };

  const updateUser = (updates: Partial<User>) => {
    setUser((prevUser) => {
      if (!prevUser) return null;
      return { ...prevUser, ...updates };
    });
  };

  const addPasswordToGoogleAccount = async (password: string) => {
    if (!token) {
      throw new Error(i18n.t('common:errors.sessionExpired'));
    }
    const response = await fetch(`${API_BASE_URL}/api/auth/google/add-password`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ password }),
    });
    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.error || i18n.t('auth:errors.addPasswordFailed'));
    }
    setUser((prev) =>
      prev
        ? {
            ...prev,
            authProvider: (data.authProvider as User['authProvider']) || 'email',
            hasPassword: data.hasPassword ?? true,
          }
        : prev
    );
  };

  const disconnectGoogle = async () => {
    if (!token) {
      throw new Error(i18n.t('common:errors.sessionExpired'));
    }
    const response = await fetch(`${API_BASE_URL}/api/auth/google/disconnect`, {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
    });
    const data = await response.json();
    if (!response.ok) {
      const error = new Error(data.error || i18n.t('auth:errors.disconnectGoogleFailed')) as Error & {
        code?: string;
      };
      error.code = data.code;
      throw error;
    }
    if (data.user) {
      setUser(data.user as User);
    } else {
      setUser((prev) =>
        prev
          ? {
              ...prev,
              authProvider: (data.authProvider as User['authProvider']) || 'email',
              hasPassword: data.hasPassword ?? true,
            }
          : prev
      );
    }
  };

  const linkGoogleAccount = async (idToken: string) => {
    if (!token) {
      throw new Error(i18n.t('common:errors.sessionExpired'));
    }
    const response = await fetch(`${API_BASE_URL}/api/auth/google/link`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ idToken }),
    });
    const data = await response.json();
    if (!response.ok) {
      const error = new Error(data.error || i18n.t('auth:errors.linkGoogleFailed')) as Error & {
        code?: string;
      };
      error.code = data.code;
      throw error;
    }
    setUser((prev) =>
      prev
        ? {
            ...prev,
            ...(data.user as Partial<User> | undefined),
            authProvider: (data.authProvider as User['authProvider']) || 'google',
          }
        : prev
    );
  };

  const addEmailToWhatsappAccount = async (email: string, password: string) => {
    if (!token) {
      throw new Error(i18n.t('common:errors.sessionExpired'));
    }
    const response = await fetch(`${API_BASE_URL}/api/auth/whatsapp/add-email`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ email, password }),
    });
    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.error || i18n.t('auth:errors.addEmailFailed'));
    }
    if (data.user) {
      setUser(data.user as User);
    } else {
      setUser((prev) => (prev ? { ...prev, email, hasPassword: true, emailVerified: false } : prev));
    }
    return { devCode: typeof data.devCode === 'string' ? data.devCode : undefined };
  };

  const verifyAddedEmail = async (email: string, code: string) => {
    if (!token) {
      throw new Error(i18n.t('common:errors.sessionExpired'));
    }
    // The email stays pending on the server until this account confirms it.
    const response = await fetch(`${API_BASE_URL}/api/auth/whatsapp/add-email/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ code }),
    });
    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.error || i18n.t('auth:errors.confirmEmailFailed'));
    }
    if (typeof data.token === 'string') {
      setToken(data.token);
      localStorage.setItem('jarvi_token', data.token);
    }
    if (data.user) {
      setUser({ ...(data.user as User), emailVerified: true });
    } else {
      setUser((prev) => (prev ? { ...prev, email, emailVerified: true } : prev));
    }
  };

  const disconnectEmailLogin = async () => {
    if (!token) {
      throw new Error(i18n.t('common:errors.sessionExpired'));
    }
    const response = await fetch(`${API_BASE_URL}/api/auth/email`, {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
    });
    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.error || i18n.t('auth:errors.disconnectEmailFailed'));
    }
    if (data.user) {
      setUser(data.user as User);
    }
  };

  const unlinkWhatsApp = async () => {
    if (!token) {
      throw new Error(i18n.t('common:errors.sessionExpired'));
    }
    const response = await fetch(`${API_BASE_URL}/api/users/whatsapp-link`, {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
    });
    const data = await response.json();
    if (!response.ok) {
      const error = new Error(data.error || i18n.t('auth:errors.unlinkWhatsappFailed')) as Error & {
        code?: string;
      };
      error.code = data.code;
      throw error;
    }
    if (data.user) {
      setUser(data.user as User);
    } else {
      setUser((prev) =>
        prev
          ? {
              ...prev,
              whatsappVerified: false,
              whatsappPhone: undefined,
              authProvider: prev.email ? (prev.authProvider === 'google' ? 'google' : 'email') : prev.authProvider,
            }
          : prev
      );
    }
    window.dispatchEvent(
      new CustomEvent('jarvi:whatsapp-link-changed', { detail: { linked: false } })
    );
  };

  const value: AuthContextType = {
    user,
    signupVisit,
    endVisit,
    token,
    isLoading,
    login,
    loginWithGoogle,
    register,
    acceptSession,
    logout,
    updateUser,
    addPasswordToGoogleAccount,
    addEmailToWhatsappAccount,
    verifyAddedEmail,
    disconnectGoogle,
    disconnectEmailLogin,
    unlinkWhatsApp,
    linkGoogleAccount,
  };

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
};
