import './guard';
import { i18n } from '../../../src/i18n';
import { StrictMode, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useTranslation } from 'react-i18next';
import App from '../../../src/App';
import { Button } from '../../../src/components/ui/Button';
import { decide, onApproval, request, type Approval } from './mailApi';
import '../../../src/styles/globals.css';
import './preview.css';

// Keep the consent copy local to this bundle. Never offer a real API transfer.
const local = i18n.getResourceBundle(i18n.language, 'apps').localValidation;
i18n.addResources(i18n.language, 'apps', {
  'mail.aiConsent': local.aiConsent, 'mail.share': local.simulate,
  'mail.upgradeInfo': local.bodyConsent, 'mail.removeInfo': local.remove,
  'mail.bodyInfo': local.bodyEnabled, 'mail.intro': local.fullIntro,
  'mail.review': local.review, 'mail.consent': local.metadata,
});
document.title = i18n.t('apps:localValidation.brand');

function Decision({ flow, name, close }: { flow?: Approval; name: string; close: () => void }) {
  const { t } = useTranslation(['apps', 'common']);
  const title = useRef<HTMLHeadingElement>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => { title.current?.focus(); }, []);
  const submit = async (allowed: boolean) => {
    setBusy(true);
    try {
      if (flow) await decide(flow, allowed);
      else if (allowed) await request('instance/reset', { confirmed: true });
      close();
    } catch {
      setFailed(true);
      setBusy(false);
    }
  };
  return (
    <main className="offline-decision">
      <strong>{t('localValidation.brand')}</strong>
      <h1 ref={title} tabIndex={-1}>{flow ? t('localValidation.consent', {
        app: flow.provider === 'gmail' ? t('catalog.gmail.name') : t('catalog.outlook-mail.name'),
      }) : t('localValidation.reset')}</h1>
      {flow ? <>
        <strong>{flow.email}</strong>
        <p>{flow.full ? t('localValidation.bodyConsent') : t('localValidation.metadata')}</p>
        <p>{t('localValidation.scope')} <code>{flow.scope}</code></p>
        <p>{t('localValidation.intro')}</p>
      </> : <p>{t('localValidation.resetInfo', { name })}</p>}
      {failed && <p role="alert">{t('mail.failed')}</p>}
      <div>
        <Button variant="secondary" disabled={busy} onClick={() => failed ? close() : submit(false)}>
          {flow && !failed ? t('localValidation.deny') : t('common:actions.cancel')}
        </Button>
        {!failed && <Button disabled={busy} variant={flow ? 'primary' : 'destructive'} onClick={() => submit(true)}>
          {flow ? t('localValidation.allow') : t('localValidation.clear')}
        </Button>}
      </div>
    </main>
  );
}

function Preview({ name }: { name: string }) {
  const { t } = useTranslation('apps');
  const [flow, setFlow] = useState<Approval>();
  const [reset, setReset] = useState(false);
  useEffect(() => onApproval(setFlow), []);

  // Swap the app for the simulated provider, without nesting an overlay
  // or disclosing the verifier in the URL or persistent browser storage.
  if (flow) return <Decision flow={flow} name={name} close={() => setFlow(undefined)} />;
  if (window !== window.top) return <App />;
  if (reset) return <Decision name={name} close={() => setReset(false)} />;
  const start = location.pathname === '/tasks' ? '/tasks' : '/apps' + location.search;
  return (
    <div className="offline-shell">
      <header>
        <strong>{t('localValidation.preview', { name })}</strong>
        <span>{t('localValidation.boundary')}</span>
        <Button variant="secondary" size="small" onClick={() => setReset(true)}>{t('localValidation.reset')}</Button>
      </header>
      <iframe title={t('localValidation.brand')} sandbox="allow-scripts allow-same-origin" src={start} />
    </div>
  );
}

async function start() {
  const root = createRoot(document.getElementById('root')!);
  try {
    const state = await request<Record<string, unknown>>('instance');
    if (state.fullUI !== true || state.simulated !== true || state.storage !== 'memory' ||
        state.external !== false || state.workers !== false || state.telemetry !== false || state.users !== 2) {
      throw new Error('Wrong host');
    }
    if (state.arrivals === true) {
      const lab = i18n.getResourceBundle(i18n.language, 'apps').arrivalLab;
      i18n.addResources(i18n.language, 'apps', {
        'mail.intro': lab.intro, 'mail.metadataAllowed': lab.manage, 'mail.bodyInfo': lab.body,
        'mail.connected': lab.connected, 'mail.changed': lab.expired, 'mail.upgradeInfo': lab.upgrade,
        'localValidation.boundary': lab.boundary, 'mail.aiConsent': lab.ai,
      });
    }
    const { name } = await request<{ name: string }>('instance/profile');
    root.render(<StrictMode><Preview name={name} /></StrictMode>);
  } catch {
    root.render(<p role="alert">{i18n.t('apps:localValidation.failed')}</p>);
  }
}
void start();
