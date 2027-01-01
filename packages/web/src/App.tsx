import { OfferGate } from './components/features/subscription/OfferGate';
import { lazy, Suspense } from 'react';
import {
  BrowserRouter as Router,
  Routes,
  Route,
  Navigate,
  useLocation,
} from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { TaskProvider } from './contexts/TaskContext';
import { CategoryProvider } from './contexts/CategoryContext';
import { ThemeProvider } from './contexts/ThemeContext';
import { BackgroundProvider } from './contexts/BackgroundContext';
import { SubscriptionProvider } from './contexts/SubscriptionContext';
import { ToastProvider } from './components/ui';
import { Loading } from './components/ui/Loading';
import { Layout } from './components/layout';
import { Login } from './pages/Login';
import { WhatsAppLogin } from './pages/Login/WhatsAppLogin';
import { OAuthConsentPage } from './pages/OAuthConsent';
import { UpgradeDialog } from './components/features/subscription/UpgradeDialog/UpgradeDialog';
import { trackPixelPage } from './lib/metaPixel';

// Lazy load pages
const VerifyPendingPage = lazy(() => import('./pages/VerifyPending'));
const VerifyEmailPage = lazy(() => import('./pages/VerifyEmail'));
const ForgotPasswordPage = lazy(() => import('./pages/ForgotPassword'));
const ResetPasswordPage = lazy(() => import('./pages/ResetPassword'));
const CriarContaPage = lazy(() => import('./pages/CriarConta'));


// Protected Route Component
const ProtectedRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, isLoading } = useAuth();

  if (isLoading) {
    return <Loading centered size="lg" />;
  }

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  if (!user.onboardingCompletedAt) {
    return <Navigate to="/criar-conta" replace />;
  }

  return (
    <>
      {children}
      <UpgradeDialog />
    </>
  );
};

// App Routes Component
const AppRoutes: React.FC = () => {
  return (
    <Router>
      <AppSwitch />
    </Router>
  );
};

function AppSwitch() {
  const location = useLocation();

  useEffect(() => trackPixelPage(location.pathname), [location.pathname]);

  return (
    <Routes location={location}>
      {/* Public routes */}
      <Route path="/login" element={<Login />} />
      <Route path="/login/whatsapp" element={<WhatsAppLogin />} />
      {/* Old address of the email login, kept for saved links. */}
      <Route
        path="/login/email"
        element={<Navigate to={{ pathname: '/login', search: location.search }} replace />}
      />
      <Route path="/oauth/consent" element={<OAuthConsentPage />} />
      <Route
        path="/criar-conta"
        element={
          <Suspense fallback={<Loading centered size="lg" />}>
            <CriarContaPage />
          </Suspense>
        }
      />
      <Route
        path="/verify-pending"
        element={
          <Suspense fallback={<Loading centered size="lg" />}>
            <VerifyPendingPage />
          </Suspense>
        }
      />
      <Route
        path="/verify-email"
        element={
          <Suspense fallback={<Loading centered size="lg" />}>
            <VerifyEmailPage />
          </Suspense>
        }
      />
      <Route
        path="/forgot-password"
        element={
          <Suspense fallback={<Loading centered size="lg" />}>
            <ForgotPasswordPage />
          </Suspense>
        }
      />
      <Route
        path="/reset-password"
        element={
          <Suspense fallback={<Loading centered size="lg" />}>
            <ResetPasswordPage />
          </Suspense>
        }
      />

      {/* Protected routes */}
      <Route
        path="/settings"
        element={
          <ProtectedRoute>
            <Layout />
          </ProtectedRoute>
        }
      />
      <Route
        path="/"
        element={
          <ProtectedRoute>
            <Layout />
          </ProtectedRoute>
        }
      />
      <Route
        path="/tasks"
        element={
          <ProtectedRoute>
            <Layout />
          </ProtectedRoute>
        }
      />
      <Route
        path="/notes/*"
        element={
          <ProtectedRoute>
            <Layout />
          </ProtectedRoute>
        }
      />
      <Route
        path="/chats/*"
        element={
          <ProtectedRoute>
            <Layout />
          </ProtectedRoute>
        }
      />
      <Route
        path="/apps"
        element={
          <ProtectedRoute>
            <Layout />
          </ProtectedRoute>
        }
      />
      <Route
        path="/finances"
        element={
          <ProtectedRoute>
            <Layout />
          </ProtectedRoute>
        }
      />
      <Route
        path="/habits"
        element={
          <ProtectedRoute>
            <Layout />
          </ProtectedRoute>
        }
      />
      <Route
        path="/goals"
        element={
          <ProtectedRoute>
            <Layout />
          </ProtectedRoute>
        }
      />
      <Route
        path="/categories"
        element={
          <ProtectedRoute>
            <Layout />
          </ProtectedRoute>
        }
      />
    </Routes>
  );
}

function App() {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 30_000,
            retry: 1,
            refetchOnWindowFocus: false,
          },
        },
      }),
  );

  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <BackgroundProvider>
          <AuthProvider>
            <SubscriptionProvider>
              <ToastProvider>
                <OfferGate>
                  <CategoryProvider>
                    <TaskProvider>
                      <AppRoutes />
                    </TaskProvider>
                  </CategoryProvider>
                </OfferGate>
              </ToastProvider>
            </SubscriptionProvider>
          </AuthProvider>
        </BackgroundProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}

export default App;
