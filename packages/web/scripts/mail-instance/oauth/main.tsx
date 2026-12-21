import './return';
import '../full/guard';
import { i18n } from '../../../src/i18n';
import { useState, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { useTranslation } from 'react-i18next';
import { Button } from '../../../src/components/ui/Button';
import { TextInput } from '../../../src/components/ui/TextInput';
import App from '../../../src/App';
import { restore, unlock } from './mailApi';
import '../../../src/styles/globals.css';
import '../full/preview.css';
import './oauth.css';

type Instance = Awaited<ReturnType<typeof unlock>>;
const local = i18n.getResourceBundle(i18n.language, 'apps');
const copy = local.oauthLab;
i18n.addResources(i18n.language, 'apps', {
  'mail.intro': copy.intro, 'mail.consent': copy.metadata, 'mail.aiConsent': copy.analysis,
  'mail.share': local.localValidation.simulate, 'mail.upgradeInfo': copy.body,
  'mail.bodyInfo': copy.enabled, 'mail.review': local.localValidation.review,
  'mail.connectFailed': copy.retry, 'mail.connected': copy.connected,
});
document.title = i18n.t('apps:oauthLab.title');

function Lab({ current }: { current?: Instance }) {
  const { t } = useTranslation('apps');
  const [instance, setInstance] = useState(current);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  if (!instance) return (
    <main className="offline-decision">
      <h1>{t('oauthLab.title')}</h1>
      <p>{t('oauthLab.warning')}</p>
      <form className="oauth-access" onSubmit={async event => {
        event.preventDefault();
        setBusy(true);
        setError(false);
        try { setInstance(await unlock(code.trim())); }
        catch { setError(true); }
        finally { setCode(''); setBusy(false); }
      }}>
        <TextInput label={t('oauthLab.code')} type="password" autoComplete="off" value={code}
          onChange={event => setCode(event.target.value)} disabled={busy} required />
        {error && <p role="alert">{t('oauthLab.invalid')}</p>}
        <Button type="submit" loading={busy}>{t('oauthLab.enter')}</Button>
      </form>
    </main>
  );
  const app = instance.provider === 'gmail' ? t('catalog.gmail.name') : t('catalog.outlook-mail.name');
  return <>
    <div className="oauth-banner">
      <strong>{t('oauthLab.banner', { name: instance.name, app })}</strong>
      <span>{instance.body ? t('oauthLab.optional') : t('oauthLab.basic')}</span>
    </div>
    <App />
  </>;
}

async function main() {
  const current = await restore().catch(() => undefined);
  createRoot(document.getElementById('root')!).render(<StrictMode><Lab current={current} /></StrictMode>);
}
void main();
