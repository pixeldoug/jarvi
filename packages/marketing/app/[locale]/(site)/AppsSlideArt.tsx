import { useLocale, useTranslations } from 'next-intl';

import { slideScreens } from './slideScreens';
import styles from './AppsSlideArt.module.css';

const A = '/assets/v2/apps';

// Copy: `v2.illustrations.apps`. The ids below are its keys.

const nav = ['tasks', 'notes', 'apps', 'search'] as const;

const navIconSize = { tasks: 24.569, notes: 19.962, apps: 24.569, search: 24.569 };

const chats = ['chat1', 'chat2', 'chat3', 'chat4'] as const;

/**
 * Connected apps, in the order their pills fly out. Only what the app really
 * connects today: Gmail and Google Calendar show "Em breve" in the app's Apps
 * page, so here they sit under "Disponíveis" as coming soon, with no pill
 * (QA, 2026-12-15). Move them back (and their pills, Figma 391:20047) once
 * the app ships them.
 */
const connected = [
  { id: 'whatsapp', icon: 'whatsapp', width: 44.052, height: 44.052 },
  { id: 'chatgpt', icon: 'chatgpt', width: 41.844, height: 41.844 },
] as const;

/** Coming soon in the app: listed without a pill and without the pulse. */
const comingSoon = [
  { id: 'gmail', icon: 'gmail', width: 42.825, height: 32.632 },
  { id: 'calendar', icon: 'google-calendar', width: 41.957, height: 41.954 },
] as const;

const pills = [
  { id: 'whatsapp', icon: 'pill-microphone', width: 30.094, height: 43.169 },
  { id: 'chatgpt', icon: 'pill-chatgpt', width: 41.844, height: 41.844 },
] as const;

const cap = (id: string) => id[0].toUpperCase() + id.slice(1);

function Icon({ name, width, height = width }: { name: string; width: number; height?: number }) {
  return <img src={`${A}/${name}.svg`} alt="" width={width} height={height} />;
}

/**
 * The "Apps" carousel slide (Figma 391:20047, 2400 × 1352), built in HTML so
 * it stays sharp on any screen. It is drawn at the Figma size and scaled to
 * the slide. While `playing`, it runs the Figma timeline (7 s, looping): the
 * app screen rises in, each connected app's icon pulses and a pill flies out
 * of it. Otherwise it rests on the last frame. Decorative: the slide has its
 * own label.
 */
export function AppsSlideArt({ playing }: { playing: boolean }) {
  const t = useTranslations('v2.illustrations.apps');
  const screens = slideScreens(A, useLocale());
  return (
    <div className={styles.frame} data-playing={playing} aria-hidden="true">
      <div className={styles.art}>
        <span className={styles.noise} />

        {/* The settings dialog behind the screen, as a faint picture. */}
        <div className={styles.dialog}>
          <img src={`${screens}/settings-dialog.png`} loading="lazy" alt="" width={879} height={1302} />
        </div>

        <div className={`${styles.sidebar} ${styles.shell}`}>
          <div className={styles.profile}>
            <div className={styles.profileButton}>
              <img src={`${A}/avatar.jpg`} alt="" className={styles.avatar} />
              <div className={styles.profileText}>
                <span className={styles.profileName}>{t('userName')}</span>
                <span className={styles.profilePlan}>{t('plan')}</span>
              </div>
            </div>
            <span className={styles.collapse}>
              <Icon name="collapse" width={30.711} />
            </span>
          </div>

          <div className={styles.sidebarBody}>
            <div className={styles.nav}>
              {nav.map((item) => (
                <div
                  key={item}
                  className={`${styles.navItem} ${item === 'apps' ? styles.navItemActive : ''}`}
                >
                  <span className={styles.navIcon}>
                    <Icon name={`nav-${item}`} width={navIconSize[item]} />
                  </span>
                  <span className={styles.navLabel}>{t(`nav.${item}`)}</span>
                </div>
              ))}
            </div>

            <div className={styles.chats}>
              <div className={styles.chatsTitle}>
                {t('chats')}
                <Icon name="caret" width={18.427} />
              </div>
              <div className={styles.chatList}>
                {chats.map((chat) => (
                  <div key={chat} className={styles.navItem}>
                    <span className={styles.navIcon}>
                      <Icon name="chat" width={24.569} />
                    </span>
                    <span className={styles.navLabel}>{t(chat)}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className={styles.sidebarFooter}>
            <div className={styles.theme}>
              <span className={styles.themeSwitch}>
                <span className={styles.themeKnob}>
                  <Icon name="sun" width={24.569} />
                </span>
              </span>
              {t('lightMode')}
            </div>
            <div className={styles.footerButtons}>
              <span className={styles.footerButton}>
                <Icon name="lightbulb" width={30.711} />
              </span>
              <span className={styles.footerButton}>
                <Icon name="bug" width={30.711} />
              </span>
            </div>
          </div>
        </div>

        <div className={`${styles.main} ${styles.shell}`}>
          <p className={styles.title}>{t('title')}</p>
          <div className={styles.sections}>
            <div className={styles.section}>
              <p className={styles.sectionTitle}>{t('connected')}</p>
              <div className={styles.appList}>
                {connected.map((app) => (
                  <div key={app.id} className={styles.app}>
                    <div className={styles.appMain}>
                      <span className={styles.tileClip}>
                        <span className={`${styles.tile} ${styles[`tile${cap(app.id)}`]}`}>
                          <Icon name={app.icon} width={app.width} height={app.height} />
                        </span>
                      </span>
                      <div className={styles.appText}>
                        <span className={styles.appName}>{t(`${app.id}.name`)}</span>
                        <span className={styles.appDetail}>{t(`${app.id}.detail`)}</span>
                      </div>
                    </div>
                    <span className={styles.more}>
                      <Icon name="more" width={31.466} />
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className={styles.section}>
              <p className={styles.sectionTitle}>{t('available')}</p>
              <div className={styles.appList}>
                {comingSoon.map((app) => (
                  <div key={app.id} className={styles.app}>
                    <div className={styles.appMain}>
                      <span className={styles.tileClip}>
                        <span className={styles.tile}>
                          <Icon name={app.icon} width={app.width} height={app.height} />
                        </span>
                      </span>
                      <div className={styles.appText}>
                        <span className={styles.appName}>{t(`${app.id}.name`)}</span>
                        <span className={styles.appDetail}>{t(`${app.id}.detail`)}</span>
                      </div>
                    </div>
                  </div>
                ))}
                <div className={styles.app}>
                  <div className={styles.appMain}>
                    <span className={styles.tileClip}>
                      <Icon name="claude" width={75.518} />
                    </span>
                    <div className={styles.appText}>
                      <span className={styles.appName}>{t('claude.name')}</span>
                      <span className={styles.appDetail}>{t('claude.detail')}</span>
                    </div>
                  </div>
                  <span className={styles.more}>
                    <Icon name="more" width={31.466} />
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>

        {pills.map((pill) => (
          <div key={pill.id} className={`${styles.pill} ${styles[`pill${cap(pill.id)}`]}`}>
            <Icon name={pill.icon} width={pill.width} height={pill.height} />
            {t(`${pill.id}.pill`)}
          </div>
        ))}
      </div>
    </div>
  );
}
