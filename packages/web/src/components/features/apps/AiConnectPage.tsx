import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Plugs } from '@phosphor-icons/react';
import { Button, Input, ListCard, ListCardGroup } from '../../ui';
import { useAuth } from '../../../contexts/AuthContext';
import { useFormat } from '../../../i18n';
import { NotesPermission } from './NotesPermission';
import styles from './AppConnectPages.module.css';

const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:3001';

interface PersonalToken {
  id: string;
  name: string;
  createdAt: string;
  scopes?: string[];
}

interface ConnectedClient {
  client_id: string;
  client_name: string | null;
  connected_at: string;
  scopes?: string[];
}

interface McpStatus {
  mcpUrl: string;
  tokens: PersonalToken[];
  clients: ConnectedClient[];
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { error_description: text };
  }
}

export function AiConnectPage() {
  const { t } = useTranslation(['apps', 'common']);
  const { formatDate } = useFormat();
  const { token } = useAuth();
  const [status, setStatus] = useState<McpStatus | null>(null);
  const [name, setName] = useState('');
  const [notesApproved, setNotesApproved] = useState(false);
  const [freshToken, setFreshToken] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [creating, setCreating] = useState(false);

  const load = async () => {
    if (!token) return;
    const response = await fetch(`${API_URL}/api/mcp/status`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = await readJson(response);
    if (!response.ok) {
      setError(typeof data.error_description === 'string' ? data.error_description : t('ai.errors.load'));
      return;
    }
    setStatus({
      mcpUrl: typeof data.mcpUrl === 'string' ? data.mcpUrl : '',
      tokens: Array.isArray(data.tokens) ? (data.tokens as PersonalToken[]) : [],
      clients: Array.isArray(data.clients) ? (data.clients as ConnectedClient[]) : [],
    });
  };

  useEffect(() => {
    void load();
    // Status is loaded once per open, and again after each mutation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const copy = async (value: string, message: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setNotice(message);
      setError('');
    } catch {
      setError(t('ai.errors.copy'));
    }
  };

  const createToken = async () => {
    if (!token || creating) return;
    setCreating(true);
    setError('');
    setNotice('');
    try {
      const response = await fetch(`${API_URL}/api/mcp/tokens`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ name, notesApproved }),
      });
      const data = await readJson(response);
      if (!response.ok || typeof data.token !== 'string') {
        setError(typeof data.error_description === 'string' ? data.error_description : t('ai.errors.create'));
        return;
      }
      setFreshToken(data.token);
      setName('');
      setNotesApproved(false);
      await load();
    } catch {
      setError(t('ai.errors.create'));
    } finally {
      setCreating(false);
    }
  };

  const revokeToken = async (id: string) => {
    if (!token) return;
    setError('');
    const response = await fetch(`${API_URL}/api/mcp/tokens/${id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!response.ok) {
      setError(t('ai.errors.revoke'));
      return;
    }
    if (freshToken) setFreshToken('');
    await load();
  };

  const disconnect = async (clientId: string) => {
    if (!token) return;
    setError('');
    const response = await fetch(`${API_URL}/api/mcp/clients/revoke`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ clientId }),
    });
    if (!response.ok) {
      setError(t('ai.errors.disconnect'));
      return;
    }
    await load();
  };

  const mcpUrl = status?.mcpUrl || '';
  const accessLabel = (scopes?: string[]) => scopes?.includes('notes')
    ? t('ai.tasksAndNotes')
    : t('ai.tasksOnly');

  return (
    <div className={styles.subPageWrapper}>
      <div className={styles.subPageAppHeader}>
        <span className={styles.iconContainer}>
          <Plugs size={24} />
        </span>
        <h1 className={styles.subPageAppName}>{t('ai.title')}</h1>
      </div>

      <p className={styles.note}>{t('ai.intro')}</p>

      <div className={styles.formSection}>
        <p className={styles.fieldLabel}>{t('ai.addressLabel')}</p>
        <div className={`${styles.inputRow} ${styles.urlRow}`}>
          <p className={styles.tokenValue}>{mcpUrl || t('ai.addressLoading')}</p>
          <Button
            variant="secondary"
            size="small"
            disabled={!mcpUrl}
            onClick={() => void copy(mcpUrl, t('ai.notices.addressCopied'))}
          >
            {t('common:actions.copy')}
          </Button>
        </div>
        <ol className={styles.steps}>
          <li>{t('ai.steps.chatgpt')}</li>
          <li>{t('ai.steps.claude')}</li>
          <li>{t('ai.steps.firstTime')}</li>
        </ol>
      </div>

      {status && status.clients.length > 0 ? (
        <div className={styles.formSection}>
          <h2 className={styles.sectionTitle}>{t('ai.connectedTitle')}</h2>
          <ListCardGroup className={styles.permissionsList}>
            {status.clients.map((client) => (
              <ListCard
                key={client.client_id}
                as="li"
                icon={<Plugs size={24} />}
                title={client.client_name || t('ai.clientFallbackName')}
                description={accessLabel(client.scopes)}
                action={
                  <Button variant="secondary" size="small" onClick={() => void disconnect(client.client_id)}>
                    {t('common:actions.disconnect')}
                  </Button>
                }
              />
            ))}
          </ListCardGroup>
        </div>
      ) : null}

      <div className={styles.formSection}>
        <h2 className={styles.sectionTitle}>{t('ai.keysTitle')}</h2>
        <p className={styles.note}>{t('ai.keysIntro')}</p>
        <form
          className={styles.formSection}
          method="post"
          onSubmit={(event) => {
            event.preventDefault();
            void createToken();
          }}
        >
          <NotesPermission
            checked={notesApproved}
            disabled={creating}
            onChange={setNotesApproved}
          />
          <div className={styles.inputRow}>
            <Input
              id="jarvi-mcp-key-name"
              name="name"
              value={name}
              label={t('ai.keyNamePlaceholder')}
              showLabel={false}
              placeholder={t('ai.keyNamePlaceholder')}
              disabled={creating}
              onChange={(event) => setName(event.target.value)}
            />
            <Button type="submit" variant="primary" size="small" disabled={creating}>
              {creating ? t('ai.creating') : t('ai.create')}
            </Button>
          </div>
        </form>
        {freshToken ? (
          <div className={styles.formSection}>
            <p className={styles.tokenValue}>{freshToken}</p>
            <Button variant="secondary" size="small" onClick={() => void copy(freshToken, t('ai.notices.keyCopied'))}>
              {t('ai.copyKey')}
            </Button>
          </div>
        ) : null}
        {status && status.tokens.length > 0 ? (
          <ListCardGroup className={styles.permissionsList}>
            {status.tokens.map((item) => (
              <ListCard
                key={item.id}
                as="li"
                icon={<Plugs size={24} />}
                title={item.name}
                description={t('ai.createdOn', {
                  access: accessLabel(item.scopes),
                  date: formatDate(item.createdAt, 'numeric'),
                })}
                action={
                  <Button variant="secondary" size="small" onClick={() => void revokeToken(item.id)}>
                    {t('ai.revoke')}
                  </Button>
                }
              />
            ))}
          </ListCardGroup>
        ) : null}
      </div>

      {error ? <p className={styles.feedbackError}>{error}</p> : null}
      {notice ? <p className={styles.feedbackSuccess}>{notice}</p> : null}
    </div>
  );
}
