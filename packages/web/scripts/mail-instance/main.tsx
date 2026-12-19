import { i18n } from '../../src/i18n';
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useTranslation } from 'react-i18next';
import { Button } from '../../src/components/ui/Button';
import { ListCard, ListCardGroup } from '../../src/components/ui/ListCard';
import '../../src/styles/globals.css';
import './local.css';

type Profile = { id: string; name: string; email: string };

async function read(path: string) {
  const response = await fetch('/api/' + path, { cache: 'no-store', credentials: 'omit', redirect: 'error' });
  if (!response.ok) throw new Error('Local check failed');
  return response.json();
}

async function verify(): Promise<Profile> {
  const [profile, instance, tasks, gmail, outlook] = await Promise.all([
    read('auth/profile'), read('instance'), read('tasks'), read('mail/gmail/status'), read('mail/outlook/status'),
  ]);
  if (!['mail-a', 'mail-b'].includes(profile.id) || instance.users !== 2 ||
      instance.storage !== 'memory' || !instance.readOnly || instance.workers !== false ||
      instance.external !== false || instance.telemetry !== false || tasks.length !== 0 ||
      [gmail, outlook].some(state => state.configured !== false || state.aiConfigured !== false ||
        state.legacy !== false || state.accounts.length !== 0)) throw new Error('Unexpected local state');
  return profile;
}

function LocalMail() {
  const { t } = useTranslation('apps');
  const [profile, setProfile] = useState<Profile>();
  const [checking, setChecking] = useState(true);
  async function refresh() {
    setChecking(true);
    try { setProfile(await verify()); }
    catch { setProfile(undefined); }
    finally { setChecking(false); }
  }
  useEffect(() => { void refresh(); }, []);
  return (
    <main>
      <header>
        <img src="/symbol.svg" alt="" width="26" height="30" />
        {t('localValidation.brand')}
      </header>
      <h1>{t('localValidation.title')}</h1>
      <p>{t('localValidation.intro')}</p>
      {profile && <>
        <section className="profile">
          <h2>{t('localValidation.profile')}</h2>
          <strong>{profile.name}</strong>
          <p>{profile.email}</p>
          <p>{t('localValidation.count')}</p>
        </section>
        <section>
          <h2>{t('localValidation.providers')}</h2>
          <ListCardGroup>
            {(['gmail', 'outlook'] as const).map(provider =>
              <ListCard key={provider} as="li"
                icon={<img src={'/' + provider + '.svg'} alt="" />}
                title={provider === 'gmail' ? t('catalog.gmail.name') : t('catalog.outlook-mail.name')}
                description={t('localValidation.blocked')} action={null} />
            )}
          </ListCardGroup>
          <p>{t('localValidation.offline')}</p>
        </section>
        <section>
          <h2>{t('localValidation.environment')}</h2>
          <strong>{t('localValidation.storage')}</strong>
          <p>{t('localValidation.storageInfo')}</p>
          <strong>{t('localValidation.policy')}</strong>
          <p>{t('localValidation.disabled')}</p>
        </section>
      </>}
      <footer>
        {checking || profile
          ? <span role="status">{checking ? t('localValidation.checking') : t('localValidation.ready')}</span>
          : <span role="alert">{t('localValidation.failed')}</span>}
        <Button loading={checking} variant="primary" onClick={refresh}>{t('localValidation.check')}</Button>
      </footer>
    </main>
  );
}

document.title = i18n.t('apps:localValidation.brand');
createRoot(document.getElementById('root')!).render(<LocalMail />);
