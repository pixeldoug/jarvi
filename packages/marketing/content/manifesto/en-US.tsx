import styles from '../../app/manifesto/ManifestoPage.module.css';

/**
 * Manifesto essay, en-US. Rendered inside the <article> of ManifestoPage.
 * Same structure and class names as ./pt-BR.tsx: they carry the typography of
 * the page. Translated from the Portuguese original, keep the two in step.
 */
export default function ManifestoEnUS() {
  return (
    <>
      <h1 className={styles.title}>How Jarvi came to be</h1>
      <p className={styles.byline}>
        <strong className={styles.bylineAuthor}>Doug Henrique</strong>
        <time dateTime="2026-10" className={styles.bylineDate}>
          October 2026
        </time>
      </p>

      <p>
        I’ve been building Jarvi since August 2025, after working as a designer at some of the
        biggest tech companies in the United States.
      </p>
      <p>
        At times, I was holding down as many as three full-time jobs at once. And I know all too
        well that there’s nothing worse than losing control of the life you have outside of work.
      </p>
      <p>
        Balancing the two isn’t easy. After finding myself in golden handcuffs, earning six
        figures a month but chained to my job, I decided to take back control of my personal
        life.
      </p>
      <p>
        And it all began alongside Jarvi: an attempt to get the personal stuff out of my head, so
        it could finally be seen and given the weight it deserved in my life. Little by little,
        things started to come into focus.
      </p>

      <h2 className={styles.manifestoTitle}>Make room for your life.</h2>
      <p className={styles.lead}>
        We spend so much of our days surrounded by tools that help us organize our work, meet
        deadlines, keep track of projects, and deliver results.
      </p>
      <p>
        But when it comes to our own lives, we still rely on memory, on notes scattered across
        different apps, and on reminders we’ve learned to ignore.
      </p>
      <p>
        An appointment we need to book. A document to renew. Something at home that needs
        fixing. The plans we keep putting off.
      </p>
      <p>Small responsibilities that pile up quietly, until they turn into worries.</p>
      <p>
        And while work takes up most of our attention, our personal lives end up getting pushed
        to later.
      </p>
      <p>
        Not because they matter less. But because, more often than not, they only get whatever
        time and energy is left over.
      </p>

      <p className={styles.belief}>
        <strong className={styles.beliefText}>I believe it should be different.</strong>
      </p>

      <p>
        Life doesn’t happen in perfectly organized lists. We remember something in the middle of
        a meeting, get a message that calls for some kind of action, or think up a plan while
        we’re busy with something else.
      </p>
      <p>We can’t always deal with everything right then. And we shouldn’t have to.</p>
      <p>
        The problem is that by the time we finally find a moment to take care of these things,
        many of them have already slipped away. Others are scattered across conversations,
        emails, calendars, and apps we don’t even remember to open.
      </p>
      <p>And even when we manage to pull it all together, we still have to decide where to start.</p>

      <p className={styles.belief}>
        <strong className={styles.beliefText}>
          I believe taking care of your own life shouldn’t take so much effort just to remember
          what needs to get done.
        </strong>
      </p>

      <p>That’s why I’m building Jarvi.</p>
      <p>
        An experience that brings together artificial intelligence and design to help you
        capture whatever crosses your mind, gather what’s scattered, and turn intentions into
        real actions.
      </p>
      <p>
        Jarvi helps you set aside what you can’t deal with right now, so you don’t have to keep
        thinking about it.
      </p>
      <p>
        And in those rare moments when you can stop and take a look at your own life, it helps
        you see what deserves your attention, set priorities, and decide where to begin.
      </p>
      <p>
        Because not everything is urgent. Not everything has to be done today. And knowing what
        can wait is part of taking care of your life, too.
      </p>
      <p>But I know that not every responsibility starts as a thought of your own.</p>
      <p>
        Some arrive as messages. Others show up in the emails, appointments, and conversations
        that make up your everyday routine.
      </p>
      <p>
        That’s why I’m building Jarvi to connect with the tools you already use, helping you
        spot and bring together what matters, with you in control of what it can access.
      </p>
      <p>Without asking you to keep an eye on everything all the time.</p>

      <p className={styles.belief}>
        <strong className={styles.beliefText}>
          I believe technology should adapt to your life, not the other way around.
        </strong>
      </p>

      <p>That also means the freedom to choose how and where you want to use it.</p>
      <p>
        Jarvi can have a space of its own, but I don’t want your life to be locked inside yet
        another app.
      </p>
      <p>
        I want your responsibilities, your priorities, and the context you build up to go with
        you, across different tools and AI assistants.
      </p>
      <p>
        Tools will change. So will assistants. But the context of your life should stay yours.
      </p>
      <p>
        And above all, I don’t believe the answer is to turn your personal life into one more
        productivity project.
      </p>
      <p>
        I don’t want you spending more time organizing tasks, keeping up with lists, or trying
        to stay on top of everything.
      </p>
      <p>I want the exact opposite.</p>
      <p>
        Fewer things crowding your head. More clarity to decide what matters. And more freedom
        to give your time and attention to the life you actually want to live.
      </p>
      <p>Jarvi won’t live your life for you. Nor will it decide what should matter.</p>
      <p>
        But it can help make sure the small responsibilities of everyday life stop stealing
        room from the things that truly matter.
      </p>
      <p>Because your personal life shouldn’t only happen in whatever time is left over.</p>

      <p className={styles.belief}>
        <strong className={styles.beliefText}>Your life deserves attention, too.</strong>
      </p>
    </>
  );
}
